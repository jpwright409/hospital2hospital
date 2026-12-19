import {certificationVersion} from "./certification.mjs";
export const registrationTermsVersion = 'placeholder-2026-11-04';
export function registrationDeclaration(form) {
 const kind=String(form.get('organization_type')??'');
 if(kind){
  const street=String(form.get('street_address')??'').trim(),postal=String(form.get('postal_code')??'').trim(),ein=String(form.get('ein')??'').replaceAll('-','').trim();
  if(!['healthcare','training','charity'].includes(kind)||street.length<2||street.length>200||!/^\d{5}(-\d{4})?$/.test(postal)|| (kind!=='healthcare'&&!/^\d{9}$/.test(ein)))throw Object.assign(new Error('Choose an organization type and complete its address and identification.'),{code:'registration_required'});
  if(form.get('authorized_facility')!=='yes'||form.get('accept_terms')!=='yes')throw Object.assign(new Error('Certify your authority and accept the displayed terms.'),{code:'registration_required'});
  const npi=String(form.get('facility_npi')??'').trim();if(kind==='healthcare'&&!/^\d{10}$/.test(npi))throw Object.assign(new Error("Enter the facility's 10-digit NPI."),{code:'registration_required'});
  const declarations={facility_npi:npi,authorized_facility:true,terms_accepted:true,terms_version:registrationTermsVersion,certification_version:certificationVersion};
  return {...declarations,facility_npi:kind==='healthcare'?declarations.facility_npi:null,organization_type:kind,street_address:street,postal_code:postal,ein:kind==='healthcare'?null:ein};
 }
 const npi=String(form.get('facility_npi')??'').trim();
 if(!/^\d{10}$/.test(npi))throw Object.assign(new Error('Enter the facility’s 10-digit NPI.'),{code:'registration_required'});
 if(form.get('authorized_facility')!=='yes'||form.get('accept_terms')!=='yes')throw Object.assign(new Error('Certify your authority to register this facility and accept the Terms and Conditions.'),{code:'registration_required'});
 return {facility_npi:npi,authorized_facility:true,terms_accepted:true,terms_version:registrationTermsVersion,certification_version:certificationVersion};
}
